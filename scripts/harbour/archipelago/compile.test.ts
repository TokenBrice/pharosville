import { spawnSync } from "node:child_process";
import { cp, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { gunzipSync, gzipSync } from "node:zlib";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { checkStage, compile, installStage, layout, manifest, root, targets } from "./stage";

// Pause selected real reads after they have obtained their bytes, without relying on scheduler timing.
const interleave = vi.hoisted(() => ({ afterRead: undefined as undefined | ((path: string) => Promise<void>) }));
vi.mock("node:fs/promises", async (original) => {
  const fs = await original<typeof import("node:fs/promises")>();
  return { ...fs, async readFile(...args: Parameters<typeof fs.readFile>) {
    const bytes = await fs.readFile(...args);
    await interleave.afterRead?.(String(args[0]));
    return bytes;
  } };
});

function barrier() {
  let release!: () => void;
  const ready = new Promise<void>(resolve => { release = resolve; });
  return { ready, release };
}

describe("Archipelago v3 fresh compile", () => {
  let tmp: string, stage: string, install: string;
  let result: Awaited<ReturnType<typeof compile>>;

  beforeAll(async () => {
    const outputs = join(root, "outputs");
    await mkdir(outputs, { recursive: true });
    tmp = await mkdtemp(join(outputs, "world-test-"));
    stage = join(tmp, "stage");
    install = join(tmp, "installation");
    await mkdir(join(install, "src/harbour/data"), { recursive: true });
    await writeFile(join(install, layout), "old layout");
    result = await compile(stage, install);
  });

  afterAll(async () => { if (tmp) await rm(tmp, { recursive: true, force: true }); });

  it("matches the committed manifest byte-for-byte with zero glTF errors and rejects tampering", async () => {
    expect(result.digest).toMatch(/^[0-9a-f]{64}$/);
    expect(result.gltfErrors).toBe(0);
    expect(await readFile(join(stage, manifest), "utf8")).toBe(await readFile(join(root, manifest), "utf8"));
    const tampered = join(tmp, "tampered");
    await cp(stage, tampered, { recursive: true });
    await writeFile(join(tampered, "public/harbour/occlusion.bvh"), "tamper");
    await expect(checkStage(tampered)).rejects.toThrow(/manifest/);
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

  it("publishes again after a rollback, and after a refused preflight", async () => {
    const path = join(install, layout);
    // (the rolled-back stage above still holds its `previous/`)
    await writeFile(path, "intervening edit");
    await expect(installStage(stage, false, install)).rejects.toThrow(/Installed files changed/);
    await writeFile(path, "old layout");
    await installStage(stage, false, install);
    expect((await readFile(path)).equals(await readFile(join(stage, layout)))).toBe(true);
    await installStage(stage, true, install);
    expect(await readFile(path, "utf8")).toBe("old layout");
  });

  it("restores a half-switched world after a killed publisher, and nothing else may touch it first", async () => {
    const lock = join(install, ".archipelago-publish.lock"), glb = "public/harbour/archipelago-west.glb";
    const pid = spawnSync(process.execPath, ["-e", ""]).pid; // a process that has already gone
    const die = async () => {
      // killed between two renames: some targets are new, the layout is still the old one, a copy is left over
      for (const name of [glb, "public/harbour/occlusion.bvh"]) await cp(join(stage, name), join(install, name));
      await writeFile(join(install, `${glb}.00000000-0000-4000-8000-000000000000.tmp`), "partial");
      await mkdir(lock);
      await writeFile(join(lock, "owner.json"), JSON.stringify({ pid, startedAt: new Date().toISOString(), stage, mode: "publish" }));
    };
    await die();
    await expect(installStage(stage, false, install)).rejects.toThrow(/world:rollback -- --stage/);
    await writeFile(join(install, glb), "someone's edit");
    await expect(installStage(stage, true, install)).rejects.toThrow(/changed since the interrupted publish/);
    await cp(join(stage, glb), join(install, glb));
    await rm(lock, { recursive: true, force: true });
    await rm(join(install, `${glb}.00000000-0000-4000-8000-000000000000.tmp`), { force: true });
    await die();
    await installStage(stage, true, install);
    expect(await readFile(join(install, layout), "utf8")).toBe("old layout");
    for (const name of targets) if (name !== layout) await expect(readFile(join(install, name))).rejects.toMatchObject({ code: "ENOENT" });
    expect((await readdir(join(install, "public/harbour"))).filter((f) => f.endsWith(".tmp"))).toEqual([]);
    await expect(readdir(lock)).rejects.toMatchObject({ code: "ENOENT" });
    // a live holder is never robbed
    await mkdir(lock);
    await writeFile(join(lock, "owner.json"), JSON.stringify({ pid: process.pid, startedAt: new Date().toISOString(), stage, mode: "publish" }));
    await expect(installStage(stage, true, install)).rejects.toThrow(/Another publish is running/);
    await rm(lock, { recursive: true });
  });

  it("refuses a stale recoverer after another has taken the same dead owner's lock", async () => {
    const lock = join(install, ".archipelago-publish.lock"), owner = join(lock, "owner.json");
    const pid = spawnSync(process.execPath, ["-e", ""]).pid;
    await mkdir(lock);
    await writeFile(owner, JSON.stringify({ pid, token: "dead", startedAt: new Date().toISOString(), stage, mode: "publish" }));
    const observed = barrier(), resume = barrier(), entered = barrier(), finish = barrier();
    let reads = 0, recoveries = 0;
    interleave.afterRead = async path => {
      if (path === owner && ++reads === 1) {
        observed.release();
        await resume.ready;
      }
      if (path === join(stage, "publication.json") && ++recoveries === 1) {
        entered.release();
        await finish.ready;
      }
    };
    const stale = installStage(stage, true, install);
    await observed.ready;
    const winner = installStage(stage, true, install);
    try {
      await entered.ready;
      const live = JSON.parse(await readFile(owner, "utf8"));
      expect(live).toMatchObject({ pid: process.pid, mode: "rollback", token: expect.any(String) });
      expect(live.token).not.toBe("dead");
      resume.release();
      await expect(stale).rejects.toThrow(/owner changed/);
      expect(recoveries).toBe(1);
      expect(JSON.parse(await readFile(owner, "utf8"))).toEqual(live);
    } finally {
      interleave.afterRead = undefined;
      resume.release();
      finish.release();
      await winner;
    }
    await expect(readdir(lock)).rejects.toMatchObject({ code: "ENOENT" });
    await expect(readFile(lock + ".recovery.lock")).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("accepts another zlib's encoding of a cell but never another cell in it", async () => {
    const gz = "public/harbour/archipelago-outer.glb.gz", recoded = join(tmp, "recoded");
    await cp(stage, recoded, { recursive: true });
    const glb = gunzipSync(await readFile(join(stage, gz))), other = gzipSync(glb, { level: 1 });
    expect(other.equals(await readFile(join(stage, gz)))).toBe(false);
    await writeFile(join(recoded, gz), other);
    expect((await checkStage(recoded)).gltfErrors).toBe(0);
    glb[glb.length - 1] ^= 1;
    await writeFile(join(recoded, gz), gzipSync(glb));
    await expect(checkStage(recoded)).rejects.toThrow();
  });
});
