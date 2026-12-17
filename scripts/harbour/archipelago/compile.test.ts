import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { checkStage, compile, installStage, layout, manifest, root } from "./stage";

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
});
