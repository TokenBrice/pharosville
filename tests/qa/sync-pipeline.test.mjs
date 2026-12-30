import { execFile } from "node:child_process";
import { copyFile, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { expect, it } from "vitest";
import { planLogos } from "../../scripts/harbour/sync-logos.mjs";
import { planBrandColors } from "../../scripts/harbour/sync-brand-colors.mjs";
import { retainAssets } from "../../scripts/harbour/retain-assets.mjs";

const run = promisify(execFile);
const repo = fileURLToPath(new URL("../../", import.meta.url));
const registry = "shared/data/stablecoins";
const yard = { id: "yard", name: "Yard Dollar", symbol: "YRD", status: "pre-launch", launchPhase: "beta",
  milestones: [{ title: "Test", date: "2026-01-01", sourceUrl: "http://example.invalid/" }] };
const svg = (fill) => `<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32"><rect width="32" height="32" fill="${fill}"/></svg>`;
const read = async (root, file) => JSON.parse(await readFile(join(root, file), "utf8"));
async function put(root, file, value) {
  const path = join(root, file);
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, typeof value === "string" ? value : JSON.stringify(value));
}

// The CLI resolves all output paths from import.meta.url. Copy its entry points
// into a disposable checkout, linking only read-only dependencies and the schema.
async function fixture({ onTestFinished }) {
  const base = await mkdtemp(join(tmpdir(), "pv-sync-"));
  onTestFinished(() => rm(base, { recursive: true, force: true }));
  const root = join(base, "target"), source = join(base, "source");
  for (const dir of ["scripts/harbour", "src/harbour/data", registry, "public/logos"]) {
    await mkdir(join(root, dir), { recursive: true });
  }
  for (const file of ["node_modules", "scripts/pharosville", "scripts/harbour/sync-schema.mjs"]) {
    await symlink(join(repo, file), join(root, file));
  }
  for (const name of ["pharos-watch", "source", "runtime", "logos", "brand-colors", "prelaunch", "listing-policy", "check"]) {
    const file = `scripts/harbour/sync-${name}.mjs`;
    await copyFile(join(repo, file), join(root, file));
  }
  await put(root, "data/logos.json", {});
  await put(root, "data/brand-colors.json", {});
  await put(root, "src/harbour/model/cemetery-logos.json", {});
  await put(root, "shared/data/dead-stablecoins.json", []);
  await put(source, "shared/data/dead-stablecoins.json", []);
  await put(source, "data/logos.json", { yard: "/logos/yard.svg", core: "/logos/core.svg" });
  await put(source, "public/logos/yard.svg", svg("#3989ba"));
  await put(source, "public/logos/core.svg", svg("#777777"));
  await mkdir(join(source, registry, "domains/reserves"), { recursive: true });
  await put(source, `${registry}/coins/yard.json`, yard);
  for (const id of ["core", "extra", "excluded"]) {
    await put(source, `${registry}/coins/${id}.json`, { id, symbol: id.toUpperCase(), name: id });
  }
  await put(source, `${registry}/canonical-order.json`, ["core", "excluded", "yard"]);
  await put(source, `${registry}/listing-decisions.json`, {
    policyVersion: "2.0", listingClassById: { core: "core-stablecoin", extra: "core-stablecoin", excluded: "excluded" },
  });
  const cli = (name, ...args) => run(process.execPath, [`scripts/harbour/sync-${name}.mjs`, ...args], {
    cwd: root, env: { PATH: process.env.PATH, TMPDIR: base }, timeout: 10_000,
  });
  const sync = () => cli("pharos-watch", "--source", source, "--payload", "none");
  const check = () => cli("check");
  const plan = (rasterHashes = {}) => planLogos({ root, source, registry: [], redirects: {}, payloadCoins: null, rasterHashes });
  return { root, source, sync, check, plan };
}

it("projects canonical active IDs, sanitizes yard data, and leaves the second sync byte-stable", async (t) => {
  const { root, sync, check } = await fixture(t);
  await put(root, "data/brand-color-overrides.json", { yard: "#123456|#789abc" });
  await sync();
  expect(await read(root, `${registry}/runtime-active-ids.json`)).toEqual(["core", "extra"]);
  const slim = await read(root, `${registry}/runtime-slim.json`);
  expect(slim).toHaveLength(1);
  expect(slim[0]).toMatchObject({ id: "yard", flags: { pegCurrency: "USD" } });
  expect(slim[0].milestones[0]).not.toHaveProperty("sourceUrl");
  expect(await read(root, "data/brand-colors.json")).toEqual({ core: "#777777|#777777", yard: "#123456|#789abc" });
  expect(await read(root, "src/harbour/data/prelaunch.json")).toMatchObject({
    count: 1, phases: { beta: 1 }, coins: [{ id: "yard", logo: "/logos/yard.svg", brandColor: "#123456" }],
  });
  expect((await check()).stdout).toContain("vendored data ok");
  const stamp = await readFile(join(root, "data/pharos-watch-sync.json"));
  expect((await sync()).stdout).toContain("already in sync");
  expect(await readFile(join(root, "data/pharos-watch-sync.json"))).toEqual(stamp);

  await rm(join(root, "public/logos/yard.svg"));
  await put(root, `${registry}/runtime-active-ids.json`, ["core", "extra", "extra"]);
  const error = await check().catch((e) => e);
  expect(error.code).toBe(1);
  expect(error.stderr).toMatch(/yard\.svg.*does not exist/);
  expect(error.stderr).toMatch(/duplicate id: extra/);
});

it("writes no books, media or stamp on duplicate yard IDs and succeeds after correction", async (t) => {
  const { source, root, sync, check } = await fixture(t);
  const duplicate = `${registry}/coins/second.json`;
  await put(source, duplicate, yard);
  await expect(sync()).rejects.toMatchObject({ code: 1, stderr: expect.stringMatching(/yard.*twice|duplicate.*yard/i) });
  expect(await read(root, "data/logos.json")).toEqual({});
  for (const file of ["public/logos/yard.svg", "data/pharos-watch-sync.json", `${registry}/runtime-slim.json`]) {
    await expect(readFile(join(root, file))).rejects.toMatchObject({ code: "ENOENT" });
  }
  await rm(join(source, duplicate));
  await sync();
  await check();
});

it("ignores nested source paths, moves aliases together and retires only obsolete media", async (t) => {
  const { root, source, plan } = await fixture(t);
  await put(root, "data/logos.json", { yard: "/logos/old.svg", alias: "/logos/old.svg", keep: "/logos/keep.svg" });
  await put(root, "public/logos/lossless.json", { "/logos/old.svg": "/logos/old.svg.lossless.webp" });
  await put(source, "data/logos.json", { yard: "/logos/yard.svg", nested: "/logos/../outside.svg", broken: "/logos/broken.png" });
  await put(source, "public/outside.svg", svg("black"));
  await put(source, "public/logos/broken.png", "invalid image");
  const result = await plan();
  expect(result.logos).toEqual({ yard: "/logos/yard.svg", alias: "/logos/yard.svg", keep: "/logos/keep.svg" });
  expect(result.deletes.sort()).toEqual(["/logos/old.svg", "/logos/old.svg.lossless.webp"]);
  expect(result.rejected[0]).toContain("broken.png");
  expect([...result.writes.keys()].sort()).toEqual(["/logos/lossless.json", "/logos/yard.svg"]);
});

it("applies overrides verbatim to refreshed logos and reports undecodable inputs", async (t) => {
  const { root, plan } = await fixture(t);
  await put(root, "data/brand-colors.json", { yard: "#000000|#ffffff" });
  await put(root, "data/brand-color-overrides.json", { yard: "#777777|#aaaaaa" });
  const { logos, writes } = await plan();
  writes.set("/logos/broken.svg", Buffer.from("invalid"));
  const result = await planBrandColors({ root, before: logos, logos: { ...logos, broken: "/logos/broken.svg" }, writes });
  expect(result.colors.yard).toBe("#777777|#aaaaaa");
  expect(result.skipped).toEqual(["broken (decode failed)"]);
});

it("refuses server errors and invalid registry data without mutating the local release", async (t) => {
  const { root } = await fixture(t);
  const current = { version: 1, release: "a".repeat(24), files: [] };
  await put(root, "asset-registry.json", current);
  for (const response of [new Response(null, { status: 503 }), Response.json({ version: 1, files: [] })]) {
    await expect(retainAssets(root, "https://example.invalid", async () => response)).rejects.toThrow(/registry/i);
    expect(await read(root, "asset-registry.json")).toEqual(current);
  }
});

it("publishes an oversized vector as a PNG, reuses its recorded hash and refreshes changed art", async (t) => {
  const { root, source, sync, plan } = await fixture(t);
  const large = (color) => svg(color) + " ".repeat(270_000);
  await put(source, "public/logos/core.svg", large("#112233"));
  await sync();
  const png = "/logos/core.png";
  expect((await read(root, "data/logos.json")).core).toBe(png);
  const { rasterized } = await read(root, "data/pharos-watch-sync.json");
  expect(rasterized[png]).toMatch(/^[a-f0-9]{12}$/);
  expect((await plan(rasterized)).writes.size).toBe(0);
  await put(source, "public/logos/core.svg", large("#123abc"));
  const changed = await plan(rasterized);
  expect(changed.rasterHashes[png]).not.toBe(rasterized[png]);
  expect(changed.writes.has(png)).toBe(true);
  expect(changed.writes.get(png)).not.toEqual(await readFile(join(root, "public", png)));
});

it("does not stamp a failed media write and converges on retry", async (t) => {
  const { root, sync, check } = await fixture(t);
  const blocked = join(root, "public/logos/yard.svg");
  await mkdir(blocked);
  await expect(sync()).rejects.toMatchObject({ code: 1, stderr: expect.stringMatching(/EISDIR|directory/i) });
  await expect(readFile(join(root, "data/pharos-watch-sync.json"))).rejects.toMatchObject({ code: "ENOENT" });
  await rm(blocked, { recursive: true });
  await sync();
  await check();
  expect(await readFile(blocked, "utf8")).toBe(svg("#3989ba"));
  expect((await sync()).stdout).toContain("already in sync");
});
