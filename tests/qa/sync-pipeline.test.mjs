import { execFile } from "node:child_process";
import { copyFile, cp, mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import sharp from "sharp";
import { expect, it } from "vitest";
import { blankImageProblem, logoTarget, losslessLogo, planLogos, safeSubpath } from "../../scripts/harbour/sync-logos.mjs";
import { loadRegistry, loadReservesDomain } from "../../scripts/harbour/sync-source.mjs";
import { buildRuntimeActiveIds } from "../../scripts/harbour/sync-runtime.mjs";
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
  for (const file of ["node_modules", "scripts/pharosville", "shared/lib"]) {
    await symlink(join(repo, file), join(root, file));
  }
  for (const name of ["pharos-watch", "source", "runtime", "logos", "brand-colors", "prelaunch", "listing-policy", "check", "schema"]) {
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
  const plan = (rasterHashes = {}, payloadCoins = null) => planLogos({ root, source, registry: [], redirects: {}, payloadCoins, rasterHashes });
  return { root, source, cli, sync, check, plan };
}

it("projects canonical active IDs, sanitizes yard data, and leaves the second sync byte-stable", async (t) => {
  const { root, sync, check } = await fixture(t);
  await put(root, "data/brand-color-overrides.json", { yard: "#123456|#789abc" });
  await sync();
  expect(await read(root, `${registry}/runtime-active-ids.json`)).toEqual(["core", "extra"]);
  expect(await read(root, `${registry}/runtime-slim.json`)).toEqual([]); // the yard is in prelaunch.json alone
  expect(await read(root, "data/brand-colors.json")).toEqual({ core: "#777777|#777777", yard: "#123456|#789abc" });
  expect(await read(root, "src/harbour/data/prelaunch.json")).toMatchObject({
    count: 1, phases: { beta: 1 }, coins: [{ id: "yard", logo: "/logos/yard.svg", brandColor: "#123456" }],
  });
  expect((await read(root, "src/harbour/data/prelaunch.json")).coins[0].milestones[0]).not.toHaveProperty("sourceUrl");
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

it("rejects each malformed frozen field before publication and in CI, then repairs a bad installed row", async (t) => {
  const { root, source, sync, check } = await fixture(t);
  const coin = { id: "ice", name: "Ice", symbol: "ICE", status: "frozen", flags: { pegCurrency: "USD" },
    obituary: { causeOfDeath: "abandoned", deathDate: "2026-01-01", peakMcap: 1000, epitaph: "Ice", obituary: "Retired",
      sourceUrl: "https://example.invalid/", sourceLabel: "Announcement" } };
  const path = `${registry}/coins/ice.json`, slimPath = `${registry}/runtime-slim.json`;
  await put(source, path, { ...coin, contracts: [{ chain: "ethereum", address: "0x0", decimals: 18 }] });
  await sync();
  const good = await read(root, slimPath);
  expect(good).toEqual([coin]);
  const before = await tree(root);
  await put(source, "public/logos/core.svg", svg("#abcdef")); // a pending media change must also stay unpublished
  for (const [field, value] of [["sourceUrl", "javascript:alert(1)"], ["deathDate", "2026-13-32"], ["peakMcap", -1], ["pegCurrency", "BOGUS_CCY"]]) {
    const bad = structuredClone(coin);
    (field === "pegCurrency" ? bad.flags : bad.obituary)[field] = value;
    await put(source, path, bad);
    await expect(sync()).rejects.toMatchObject({ code: 1, stderr: expect.stringContaining(`runtime-slim.json (frozen): 0.${field === "pegCurrency" ? "flags" : "obituary"}.${field}`) });
    expect(await tree(root)).toEqual(before);
  }
  const broken = structuredClone(coin);
  Object.assign(broken.obituary, { sourceUrl: "javascript:alert(1)", deathDate: "2026-13-32", peakMcap: -1 });
  broken.flags.pegCurrency = "BOGUS_CCY";
  await put(root, slimPath, [broken]);
  const failure = await check().catch((error) => error);
  expect(failure.code).toBe(1);
  for (const field of ["sourceUrl", "deathDate", "peakMcap", "pegCurrency"]) expect(failure.stderr).toContain(field);
  await put(root, slimPath, [...good, { ...yard, flags: { pegCurrency: "USD" } }]);
  await expect(check()).rejects.toMatchObject({ stderr: expect.stringContaining('entry yard has unexpected status "pre-launch"') });
  await put(source, path, coin);
  await sync();
  expect(await read(root, slimPath)).toEqual(good);
  await check();
}, 20_000);

it("never turns an explicit null peg or a malformed flags or llamaId into a published frozen row", async (t) => {
  const { root, source, sync, check } = await fixture(t);
  const slimPath = `${registry}/runtime-slim.json`, path = `${registry}/coins/aeur-anchored-coins.json`;
  const euro = (await read(repo, slimPath)).find((row) => row.id === "aeur-anchored-coins");
  expect(euro.flags.pegCurrency).toBe("EUR");
  await put(source, path, { ...euro, llamaId: "89" });
  await sync();
  expect(await read(root, slimPath)).toEqual([{ ...euro, llamaId: "89" }]);
  const before = await tree(root);
  await put(source, "public/logos/core.svg", svg("#abcdef"));
  for (const [patch, field] of [
    [{ flags: { ...euro.flags, pegCurrency: null } }, "flags.pegCurrency"], [{ flags: null }, "flags"], [{ flags: ["EUR"] }, "flags"],
    [{ llamaId: ["89"] }, "llamaId"], [{ llamaId: { id: "89" } }, "llamaId"],
  ]) {
    await put(source, path, { ...euro, ...patch });
    await expect(sync(), JSON.stringify(patch)).rejects.toMatchObject({ code: 1, stderr: expect.stringContaining(`runtime-slim.json (frozen): 0.${field}: `) });
    expect(await tree(root)).toEqual(before);
  }
  await put(root, slimPath, [{ ...euro, llamaId: ["89"] }]);
  await expect(check()).rejects.toMatchObject({ code: 1, stderr: expect.stringContaining("0.llamaId: ") });

  // upstream's default is for an absent currency alone
  for (const flags of [undefined, {}]) {
    await put(source, path, { ...euro, flags });
    await sync();
    expect((await read(root, slimPath))[0].flags).toEqual({ pegCurrency: "USD" });
  }
}, 30_000);

it("requires every frozen row in the policy, even an empty one, and allows policy ids without an obituary", async (t) => {
  const { root, source, sync, check } = await fixture(t);
  const [row] = await read(repo, `${registry}/runtime-slim.json`);
  await put(source, `${registry}/coins/${row.id}.json`, row);
  await put(source, `${registry}/coins/silent.json`, { ...row, id: "silent", obituary: undefined });
  await sync();
  await check();
  const policyPath = `${registry}/listing-policy.json`, policy = await read(root, policyPath);
  expect(policy.frozenIds.toSorted()).toEqual([row.id, "silent"].toSorted());
  expect((await read(root, `${registry}/runtime-slim.json`)).map(({ id }) => id)).toEqual([row.id]);
  for (const frozenIds of [[], ["silent"]]) {
    await put(root, policyPath, { ...policy, frozenIds });
    await expect(check()).rejects.toMatchObject({ code: 1, stderr: expect.stringContaining(`frozen entry ${row.id} is missing from ${policyPath}.frozenIds`) });
  }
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

it("keeps a retired top-level logo, and its alternate, while a grave shares it", async (t) => {
  const { root, plan } = await fixture(t);
  await put(root, "public/logos/lossless.json", {});
  for (const name of ["grave", "spare"]) await put(root, `public/logos/${name}.svg`, svg("red"));
  await put(root, "data/logos.json", { yard: "/logos/grave.svg", core: "/logos/spare.svg" });
  await put(root, "src/harbour/model/cemetery-logos.json", { "grave-2024-01": "/logos/grave.svg", "own-2024-01": "/logos/cemetery/own.png" });
  const result = await plan();
  expect(result.logos).toEqual({ yard: "/logos/yard.svg", core: "/logos/core.svg" });
  expect(result.deletes).toEqual(["/logos/spare.svg"]);
});

/** Council 4's probe: a well-formed 64 px image that draws nothing. */
const blank = '<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64"><rect width="64" height="64" fill="none"/></svg>';

it("refuses a blank or undecodable refresh of a mark a grave shares, and keeps the good one", async (t) => {
  const { root, source, sync, check, plan } = await fixture(t);
  const saga = "/logos/308-saga-dollar.svg", raster = "/logos/9-gone.png";
  const good = await readFile(join(repo, "public", saga), "utf8"), redrawn = svg("#baf6ae");
  await put(root, `public${saga}`, good);
  await put(root, "data/logos.json", { 308: saga, 9: "/logos/9-gone.svg", 10: "/logos/10-free.svg" });
  await put(root, "src/harbour/model/cemetery-logos.json", { "d-saga-dollar-2026-01": saga, "gone-2024-01": raster });
  await put(root, "public/logos/9-gone.svg", svg("red"));
  await put(root, "public/logos/10-free.svg", svg("red"));
  await writeFile(join(root, `public${raster}`), await png("red"));

  // the numeric fallback reads the source's cemetery; an oversized vector lands on the .png beside it
  await put(source, "public/logos/cemetery/saga-dollar.svg", blank);
  await put(source, "public/logos/cemetery/gone.svg", blank + " ".repeat(270_000));
  await put(source, "public/logos/cemetery/free.svg", blank);
  const { stdout } = await sync();
  expect(stdout).toMatch(/refused broken source logos.*308-saga-dollar\.svg: has no visible pixels/);
  expect(stdout).toMatch(/9-gone\.svg: has no visible pixels, and a grave shares \/logos\/9-gone\.png/);
  expect(await readFile(join(root, `public${saga}`), "utf8")).toBe(good);
  expect(await readFile(join(root, `public${raster}`))).toEqual(await png("red"));
  expect((await read(root, "data/logos.json"))[308]).toBe(saga);
  expect((await read(root, "data/pharos-watch-sync.json")).rasterized).toEqual({}); // so the refusal repeats until the source is fixed
  expect(await readFile(join(root, "public/logos/10-free.svg"), "utf8")).toBe(blank); // no grave: the emblem build judges it
  await check();
  expect((await sync()).stdout).toContain("already in sync");

  await put(source, "public/logos/cemetery/saga-dollar.svg", '<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64"><g></svg>');
  const undecodable = await plan();
  expect(undecodable.rejected.join()).toMatch(/308-saga-dollar\.svg: cannot be decoded/);
  expect(undecodable.writes.has(saga)).toBe(false);

  await put(source, "public/logos/cemetery/saga-dollar.svg", redrawn);
  await sync();
  expect(await readFile(join(root, `public${saga}`), "utf8")).toBe(redrawn);
}, 20_000);

it("fails the runtime-media check on an installed grave mark that shows nothing", async ({ onTestFinished }) => {
  const root = await mkdtemp(join(tmpdir(), "pv-media-"));
  onTestFinished(() => rm(root, { recursive: true, force: true }));
  for (const [dir, own] of [[".", "public"], ["public", "logos"]]) {
    await mkdir(join(root, dir, own), { recursive: true });
    for (const name of await readdir(join(repo, dir))) if (name !== own) await symlink(join(repo, dir, name), join(root, dir, name));
  }
  await cp(join(repo, "public/logos"), join(root, "public/logos"), { recursive: true });
  const validate = () => run(process.execPath, [join(repo, "scripts/pharosville/validate-runtime-media.mjs")], { cwd: root, timeout: 20_000 });
  await validate();
  await put(root, "public/logos/308-saga-dollar.svg", blank);
  await expect(validate()).rejects.toMatchObject({ code: 1, stderr: expect.stringMatching(/shows nothing: \/logos\/308-saga-dollar\.svg has no visible pixels/) });
  expect(await blankImageProblem(Buffer.from("invalid image"))).toMatch(/^cannot be decoded/);
}, 30_000);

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

/** Every file under `dir` with its bytes, for "nothing changed" assertions. */
async function tree(dir) {
  const entries = (await readdir(dir, { recursive: true, withFileTypes: true })).filter((entry) => entry.isFile());
  return Object.fromEntries(await Promise.all(entries.map(async (entry) => {
    const path = join(entry.parentPath, entry.name);
    return [path, (await readFile(path)).toString("base64")];
  })));
}
/** A 32 px PNG with enough repetition that its lossless WebP is the smaller file. */
const png = (color) => sharp(Buffer.from(svg(color))).png({ compressionLevel: 0 }).toBuffer();

it("contains every logo path", () => {
  expect(safeSubpath("/base", "/logos/a.png")).toBe("/base/logos/a.png");
  for (const rel of ["/../a.png", "/logos/../../a.png", "../a.png", "/logos\\..\\a.png", "/a\0.png", "/", "", null, ["/logos/a.png"]]) {
    expect(safeSubpath("/base", rel), String(rel)).toBeNull();
  }
  expect(logoTarget("/repo", "/logos/a.png")).toBe("/repo/public/logos/a.png");
  expect(logoTarget("/repo", "/logos/lossless.json")).toBe("/repo/public/logos/lossless.json");
  for (const p of ["/logos/cemetery/a.png", "/logos/../a.png", "/logos/notes.txt", "/index.html", undefined]) {
    expect(logoTarget("/repo", p), String(p)).toBeNull();
  }
});

it("never reads a cemetery logo or a symlink from outside the source's public/", async (t) => {
  const { source, plan } = await fixture(t);
  await put(source, "secret.svg", svg("red"));
  await put(source, "public/logos/cemetery/ok.svg", svg("blue"));
  await symlink(join(source, "secret.svg"), join(source, "public/logos/cemetery/link.svg"));
  await symlink(join(source, "secret.svg"), join(source, "public/logos/core-link.svg"));
  await put(source, "data/logos.json", { linked: "/logos/core-link.svg" });
  const row = (symbol, logo) => ({ symbol, name: `${symbol} coin`, logo });
  await put(source, "shared/data/dead-stablecoins.json", [
    row("AAA", "../../../secret.svg"), row("BBB", "/logos/cemetery/../../../secret.svg"), row("CCC", "link.svg"), row("DDD", "ok.svg"),
  ]);
  const payload = ["AAA", "BBB", "CCC", "DDD"].map((symbol, i) => ({ id: `${i + 1}`, symbol, name: `${symbol} coin` }));
  const result = await plan({}, payload);
  expect(result.logos).toEqual({ 4: "/logos/4-ok.svg" });
  expect([...result.writes.keys()].sort()).toEqual(["/logos/4-ok.svg", "/logos/lossless.json"]);
  expect(result.payloadMissing).toEqual(["1 AAA", "2 BBB", "3 CCC"]);
  expect(result.rejected.join("\n")).toMatch(/secret\.svg: cemetery logo is outside[^]*resolves outside public/);
});

it("retires only its own alternates, whatever lossless.json names", async (t) => {
  const { root, sync, check, plan } = await fixture(t);
  await sync();
  const outside = join(root, "data/logos.json"), core = join(root, "public/logos/core.svg");
  await put(root, "public/keep.lossless.webp", "keep");
  await put(root, "public/logos/gone.png.lossless.webp", "stale");
  await put(root, "public/logos/lossless.json", {
    a: "/logos/../../data/logos.json", b: "../../data/logos.json", c: "/keep.lossless.webp", d: "/logos/core.svg",
    e: "/logos/../keep.lossless.webp", f: 7, g: "/logos/gone.png.lossless.webp", h: "/logos/absent.png.lossless.webp",
  });
  expect((await plan()).deletes).toEqual(["/logos/absent.png.lossless.webp", "/logos/gone.png.lossless.webp"]);
  const before = [await readFile(outside, "utf8"), await readFile(core, "utf8")];
  await sync(); // the absent file is not an error
  await check();
  expect([await readFile(outside, "utf8"), await readFile(core, "utf8")]).toEqual(before);
  expect(await readFile(join(root, "public/keep.lossless.webp"), "utf8")).toBe("keep");
  await expect(readFile(join(root, "public/logos/gone.png.lossless.webp"))).rejects.toMatchObject({ code: "ENOENT" });
});

it("rejects duplicate coin ids by file, and never lists an active id twice", async (t) => {
  const { source } = await fixture(t);
  await put(source, `${registry}/coins/other.json`, { id: "core", symbol: "C2", name: "Core again" });
  await expect(loadRegistry(source)).rejects.toThrow(/Duplicate stablecoin id "core" in coins\/core\.json and coins\/other\.json/);
  await put(source, `${registry}/domains/reserves/a.json`, { id: "core" });
  await put(source, `${registry}/domains/reserves/core.json`, {});
  await expect(loadReservesDomain(source)).rejects.toThrow(/Duplicate stablecoin id "core"/);
  const coins = ["x", "x", "y"].map((id) => ({ id, name: id, symbol: id }));
  expect(JSON.parse(buildRuntimeActiveIds(coins, ["y", "y"], { listingClassById: {} }))).toEqual(["y", "x"]);
});

it("refuses a corrupt oversized vector and renders one over a PNG whose origin is not recorded", async (t) => {
  const { root, source, plan } = await fixture(t);
  await put(source, "public/logos/core.svg", "<svg broken" + " ".repeat(270_000));
  const refused = await plan();
  expect(refused.rejected).toEqual([expect.stringMatching(/core\.svg: cannot be rasterised/)]);
  expect(refused.logos).toEqual({ yard: "/logos/yard.svg" });

  await put(source, "public/logos/core.svg", svg("#112233") + " ".repeat(270_000));
  await writeFile(join(root, "public/logos/core.png"), await png("red")); // the source used to ship a PNG of this name
  const { writes, rasterHashes } = await plan();
  const fresh = writes.get("/logos/core.png");
  expect(fresh).toBeDefined();
  await writeFile(join(root, "public/logos/core.png"), fresh);
  expect((await plan()).writes.has("/logos/core.png")).toBe(false); // same pixels: no churn, hash or not
  expect((await plan(rasterHashes)).writes.has("/logos/core.png")).toBe(false);
});

it("keeps an unchanged original's exact alternate and replaces a wrong one", async (t) => {
  const { root, source, sync, plan } = await fixture(t);
  await put(source, "data/logos.json", { yard: "/logos/yard.png", core: "/logos/core.png" });
  for (const [name, color] of [["yard", "#3989ba"], ["core", "#777777"]]) await writeFile(join(source, `public/logos/${name}.png`), await png(color));
  await sync();
  const alternate = join(root, "public/logos/core.png.lossless.webp");
  expect(Object.keys(await read(root, "public/logos/lossless.json"))).toEqual(["/logos/core.png", "/logos/yard.png"]);

  // exact, but not the encoder's own output: a re-encode would write it again
  const other = await sharp(await png("#777777")).webp({ lossless: true, exact: true, effort: 0 }).withXmp("<x/>").toBuffer();
  await writeFile(alternate, other);
  expect((await plan()).writes.size).toBe(0);
  const wrong = (await losslessLogo("/logos/core.png", await png("#777778"))).bytes;
  await writeFile(alternate, wrong);
  const repaired = (await plan()).writes.get("/logos/core.png.lossless.webp");
  expect((await sharp(repaired).ensureAlpha().raw().toBuffer()).subarray(0, 3)).toEqual(Buffer.from([0x77, 0x77, 0x77]));
});

it("publishes media before the books that name it, whole files only", async (t) => {
  const { root, sync, check } = await fixture(t);
  await sync();
  const before = await tree(root);
  // the last book in the order cannot be replaced: the media and earlier books are whole, the stamp is not moved
  const cards = join(root, `${registry}/social-cards.json`);
  await rm(cards);
  await mkdir(cards);
  await expect(sync()).rejects.toMatchObject({ code: 1 });
  await rm(cards, { recursive: true });
  await sync();
  await check();
  expect(await tree(root)).toEqual(before);

  // a book that cannot be staged stops the run before any rename
  const fresh = await fixture(t);
  await rm(join(fresh.root, "src/harbour/data"), { recursive: true });
  await expect(fresh.sync()).rejects.toMatchObject({ code: 1 });
  expect(await readdir(join(fresh.root, "public/logos"))).toEqual([]);
  expect(await read(fresh.root, "data/logos.json")).toEqual({});
});

it("validates the whole plan before writing, and refuses options it does not know", async (t) => {
  const { root, sync, cli, source } = await fixture(t);
  await put(root, "data/logos.json", { ghost: "/logos/ghost.svg" });
  const before = await tree(root);
  await expect(sync()).rejects.toMatchObject({ code: 1, stderr: expect.stringMatching(/ghost\.svg does not exist[^]*/) });
  expect(await tree(root)).toEqual(before);
  await expect(cli("pharos-watch", "--source", source, "--payloda", "none")).rejects.toMatchObject({ stderr: expect.stringContaining("--payloda") });
  await expect(cli("pharos-watch", "--repo=--upload-pack=x")).rejects.toMatchObject({ stderr: expect.stringContaining("Invalid --repo") });
});

it("removes its clone when git fails", async (t) => {
  const { root, cli } = await fixture(t);
  await expect(cli("pharos-watch", "--repo", join(root, "absent.git"), "--payload", "none")).rejects.toMatchObject({ code: 1 });
  expect((await readdir(join(root, ".."))).sort()).toEqual(["source", "target"]);
});

it("applies an override to a coin whose colour and logo did not change", async (t) => {
  const { root, sync, cli, source } = await fixture(t);
  await sync();
  await put(root, "data/brand-color-overrides.json", { core: "#010203|#040506" });
  await sync();
  expect((await read(root, "data/brand-colors.json")).core).toBe("#010203|#040506");
  expect((await sync()).stdout).toContain("already in sync");

  // removing it keeps the colour until the coin is recomputed
  await rm(join(root, "data/brand-color-overrides.json"));
  await sync();
  expect((await read(root, "data/brand-colors.json")).core).toBe("#010203|#040506");
  await cli("pharos-watch", "--source", source, "--payload", "none", "--recompute", "core");
  expect((await read(root, "data/brand-colors.json")).core).toBe("#777777|#777777");

  await put(root, "data/brand-color-overrides.json", { core: "red" });
  await expect(sync()).rejects.toMatchObject({ stderr: expect.stringMatching(/brand-color-overrides\.json.*core/) });
});

it("gives a white-only logo a slate livery and still skips an empty one", async (t) => {
  const { root } = await fixture(t);
  const writes = new Map([["/logos/white.svg", Buffer.from(svg("#ffffff"))], ["/logos/empty.svg", Buffer.from(svg("none"))]]);
  const logos = { white: "/logos/white.svg", empty: "/logos/empty.svg" };
  const result = await planBrandColors({ root, before: {}, logos, writes });
  expect(result.colors).toEqual({ white: "#3a4654|#5c6b7a" });
  expect(result.skipped).toEqual(["empty (no usable pixels)"]);
});

const assetFile = (letter) => ({
  url: `/harbour/_immutable/${letter.repeat(24)}/asset.bin`, sha256: letter.repeat(64), bytes: 1, encoding: null,
});

it("rejects empty, duplicate and incomplete live or retained inventories before copying assets", async (t) => {
  const { root } = await fixture(t);
  const a = assetFile("a"), b = assetFile("b");
  const current = { version: 1, release: "a".repeat(24), files: [a], urls: { image: a.url }, models: { hull: { url: a.url } } };
  await put(root, "asset-registry.json", current);
  const before = await tree(root);
  const live = { ...current, release: "b".repeat(24), files: [a, b], models: { hull: { url: b.url } } };
  const retain = (value) => retainAssets(root, "https://example.invalid", async () => Response.json(value), { allowInitial: true });
  for (const files of [[], [a, b, b], [a], [b]]) {
    const bad = { ...live, files };
    await expect(retain(bad)).rejects.toThrow(/Invalid live asset registry/);
    await expect(retain({ ...current, previous: bad })).rejects.toThrow(/Invalid live previous generation/);
    expect(await tree(root)).toEqual(before);
  }
  await expect(retain({ ...current, previous: { release: live.release, files: [a, a] } })).rejects.toThrow(/duplicate file/);
  await retain({ ...current, previous: { release: live.release, files: [a] } });
  expect((await read(root, "asset-registry.json")).previous).toEqual({ release: live.release, files: [a] });
});

it("fails retention closed without a live registry unless the deployment is declared initial", async (t) => {
  const { root } = await fixture(t);
  const current = { version: 1, release: "a".repeat(24), files: [assetFile("a")] };
  await put(root, "asset-registry.json", current);
  const html = () => new Response("<!doctype html>", { headers: { "content-type": "text/html" } });
  const missing = () => new Response(null, { status: 404 });
  const retain = (respond, options) => retainAssets(root, "https://example.invalid", async (_url, init) => {
    expect(init.signal).toBeInstanceOf(AbortSignal);
    return respond();
  }, options);
  for (const respond of [html, missing]) {
    await expect(retain(respond)).rejects.toThrow(/registry missing.*--allow-initial/);
    await expect(retain(respond, { allowInitial: true })).resolves.toBeUndefined();
  }
  await expect(retain(() => new Response("{", { headers: { "content-type": "application/json" } }), { allowInitial: true })).rejects.toThrow(/Invalid live asset registry/);
  await expect(retain(() => Response.json(null))).rejects.toThrow(/Invalid live asset registry/);

  // a dist/ that still holds an older generation is refused, before anything is fetched or written
  await put(root, `harbour/_immutable/${"c".repeat(24)}/old.bin.br`, "old");
  for (const live of [current, { ...current, release: "b".repeat(24) }]) {
    await expect(retain(() => Response.json(live))).rejects.toThrow(/older asset registry generation/);
  }
  expect(await read(root, "asset-registry.json")).toEqual(current);
});

it("fails the emblem build on an undecodable or empty logo and keeps a white mark visible", async ({ onTestFinished }) => {
  const base = await mkdtemp(join(tmpdir(), "pv-emblems-"));
  onTestFinished(() => rm(base, { recursive: true, force: true }));
  const root = join(base, "a #b"); // a path that is not its own URL
  for (const dir of ["scripts/harbour", "public/harbour"]) await mkdir(join(root, dir), { recursive: true });
  await symlink(join(repo, "node_modules"), join(root, "node_modules"));
  const script = join(root, "scripts/harbour/build-emblems.mjs");
  await copyFile(join(repo, "scripts/harbour/build-emblems.mjs"), script);
  const build = () => run(process.execPath, [script], { timeout: 20_000 });
  const mark = (fill) => `<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32"><path d="M4 4h24v8H4z" fill="${fill}"/></svg>`;
  await put(root, `${registry}/listing-policy.json`, { excludedIds: ["out"], frozenIds: ["ice"], variantIds: ["var"], reviewHoldIds: ["hold"] });
  await put(root, "public/logos/a.svg", mark("#ffffff"));
  await put(root, "public/logos/b.svg", mark("#2255aa"));
  for (const [name, body] of [["bad.png", "invalid image"], ["empty.svg", mark("none")]]) {
    await put(root, `public/logos/${name}`, body);
    await put(root, "data/logos.json", { a: "/logos/a.svg", c: `/logos/${name}` });
    await expect(build()).rejects.toMatchObject({ code: 1, stderr: expect.stringContaining(name) });
    expect(await readdir(join(root, "public/harbour"))).toEqual([]);
  }
  // the logos of coins that never sail are not even read
  const ashore = Object.fromEntries(["7", "out", "ice", "var", "hold"].map((id) => [id, "/logos/bad.png"]));
  await put(root, "data/logos.json", { a: "/logos/a.svg", b: "/logos/b.svg", twin: "/logos/b.svg", ...ashore });
  await build();
  expect((await read(root, "public/harbour/emblems.json")).ids).toEqual({ a: 0, b: 1, twin: 1 });
  expect((await readdir(join(root, "public/harbour"))).sort()).toEqual(["emblems.avif", "emblems.json", "emblems.webp"]);
  const { data, info } = await sharp(join(root, "public/harbour/emblems.webp")).raw().toBuffer({ resolveWithObject: true });
  /** Within the lossy encoder's reach of the colour drawn there. */
  const near = (x, y, rgb) => rgb.every((v, c) => Math.abs(data[(y * info.width + x) * info.channels + c] - v) <= 12);
  expect(near(64, 64, [255, 255, 255])).toBe(true); // the white mark
  expect(near(64, 14, [0x21, 0x2b, 0x3a])).toBe(true); // on ink
  expect(near(128 + 64, 14, [255, 255, 255])).toBe(true); // any other mark stays on white
});

it("writes wreck capacities in the manifest's own format and fails on what it cannot count", async ({ onTestFinished }) => {
  const root = await mkdtemp(join(tmpdir(), "pv-wrecks-"));
  onTestFinished(() => rm(root, { recursive: true, force: true }));
  const kit = "public/harbour/kit", script = join(root, "scripts/harbour/wreck-capacity.mjs");
  await mkdir(dirname(script), { recursive: true });
  for (const file of ["wreck-capacity.mjs", "glb-json.mjs"]) await copyFile(join(repo, "scripts/harbour", file), join(root, "scripts/harbour", file));
  const capacity = (...args) => run(process.execPath, [script, ...args]);
  const shipped = await readFile(join(repo, kit, "manifest.json"), "utf8");
  const manifest = JSON.parse(shipped);
  const [first, second] = manifest.wreck_kit.items;
  for (const item of [first, second]) await mkdir(join(root, kit), { recursive: true }).then(() => copyFile(join(repo, kit, item.file), join(root, kit, item.file)));
  manifest.wreck_kit.items = [first, second];
  const expected = `${JSON.stringify(manifest, null, 2)}\n`;
  first.capacity = { full: { vertices: 1, indices: 1 } };
  const stale = { ...manifest, wreck_kit: { ...manifest.wreck_kit, items: [first, { ...second, capacity: undefined }] } };
  await put(root, `${kit}/manifest.json`, `${JSON.stringify(stale, null, 2)}\n`);
  await expect(capacity("--check")).rejects.toMatchObject({ stderr: expect.stringContaining(`Stale wreck capacity: ${first.id}, ${second.id}`) });
  await capacity();
  expect(JSON.parse(await readFile(join(root, kit, "manifest.json"), "utf8"))).toEqual(JSON.parse(expected));
  await capacity("--check");
  await put(root, `${kit}/manifest.json`, { hulls: [] });
  await expect(capacity()).rejects.toMatchObject({ stderr: expect.stringContaining("has no wreck_kit items") });
});

const python = await run("python3", ["-c", "import fcntl"]).then(() => true, () => false);
it.skipIf(!python)("Blender exporters publish staged files whole and never lose a parallel manifest update", async ({ onTestFinished }) => {
  const root = await mkdtemp(join(tmpdir(), "pv-exporters-"));
  onTestFinished(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, "outputs/harbour"), { recursive: true });
  // Copy the shared module with its relative root intact so its real default kit lock lives in the scratch tree.
  const helper = "scripts/harbour/blender/_export_util.py";
  await mkdir(dirname(join(root, helper)), { recursive: true });
  await copyFile(join(repo, helper), join(root, helper));
  await writeFile(join(root, "probe.py"), `
import ast, json, os, sys
ROOT, script, step = sys.argv[1:4]
sys.path.insert(0, os.path.join(ROOT, 'scripts', 'harbour', 'blender'))
from _export_util import check_glb, export_dirs, install, manifest_lock, write_manifest

name = os.path.basename(os.path.dirname(script))
kit = name in ('hulls', 'titans', 'wrecks')
direct_install = name in ('wrecks', 'vegetation')
path = os.path.join(ROOT, 'manifest.json')
if step == 'merge':
    for i in range(20):
        with manifest_lock():
            M = json.load(open(path, encoding='utf-8'))
            M[f'{name}-{i}'] = [i + 0.0, -0.0, 0.5]
            write_manifest(path, M)
elif step == 'install':
    # Check wiring without importing bpy, then exercise the actual helpers.
    tree = ast.parse(open(script, encoding='utf-8').read())
    imported = {a.name for n in tree.body if isinstance(n, ast.ImportFrom) and n.module == '_export_util' for a in n.names}
    calls = {n.func.id: n for n in ast.walk(tree) if isinstance(n, ast.Call) and isinstance(n.func, ast.Name)}
    needed = {'compress', 'export_dirs', 'manifest_lock', 'install' if direct_install else 'write_manifest'}
    if name in ('titans', 'ports', 'pharos', 'vegetation'):
        needed.add('gzip_file')
    assert needed <= imported and needed <= calls.keys(), name
    if kit:
        assert not calls['manifest_lock'].args and not calls['manifest_lock'].keywords
    p = lambda n: os.path.join(ROOT, n)
    try:
        with export_dirs(ROOT) as (work, raw, staged), export_dirs(ROOT) as (work2, raw2, staged2):
            assert raw != raw2 and staged != staged2 and all(map(os.path.isdir, [raw, raw2, staged, staged2]))
            install([(p('new-a'), p('a')), (p('missing'), p('b'))])
    except FileNotFoundError:
        assert not os.path.exists(work) and not os.path.exists(work2)
        print('refused')
elif step == 'rollback':
    p = lambda n: os.path.join(ROOT, n)
    pairs = [(p('new-a'), p(n)) for n in ('a', 'created', 'b')]
    before = {n: open(p(n), 'rb').read() for n in os.listdir(ROOT) if os.path.isfile(p(n))}
    replace = os.replace
    for fail in ('created', 'b', 'manifest.json'):
        swaps = []
        def injected(src, dst):
            if not swaps and not direct_install:
                with open(f'{path}.{os.getpid()}.manifest.tmp', encoding='utf-8') as manifest:
                    assert json.load(manifest) == {'attempt': fail}
            swaps.append(os.path.basename(dst))
            if dst == p(fail):
                raise OSError('injected swap failure')
            replace(src, dst)
        os.replace = injected
        try:
            if direct_install:
                install([*pairs, (p('new-a'), path)])
            else:
                write_manifest(path, {'attempt': fail}, pairs, kit=kit)
        except OSError as error:
            assert str(error) == 'injected swap failure'
        else:
            raise AssertionError('publish did not reach ' + fail)
        finally:
            os.replace = replace
        assert swaps[swaps.index(fail)+1:] == (['b', 'a'] if fail == 'manifest.json' else ['a'])
        assert before == {n: open(p(n), 'rb').read() for n in os.listdir(ROOT) if os.path.isfile(p(n))}
elif step == 'check':
    check_glb(sys.argv[4])
`);
  const blender = (name) => join(repo, "scripts/harbour/blender", name, name === "ports" ? "build_ports.py" : "export.py");
  const probe = (name, ...args) => run("python3", ["-I", join(root, "probe.py"), root, blender(name), ...args]);
  await put(root, "manifest.json", "{}\n");
  await Promise.all(["hulls", "titans", "wrecks"].map((name) => probe(name, "merge")));
  const text = await readFile(join(root, "manifest.json"), "utf8"), merged = JSON.parse(text);
  expect(Object.keys(merged)).toHaveLength(60);
  expect(text).toBe(`${JSON.stringify(merged, null, 2)}\n`);

  const exporters = ["pharos", "titans", "hulls", "civic", "wrecks", "ports", "vegetation"];
  for (const name of exporters) {
    for (const [file, body] of [["a", "shipped a"], ["b", "shipped b"], ["new-a", "new"]]) await put(root, file, body);
    expect((await probe(name, "install")).stdout, name).toBe("refused\n");
    await probe(name, "rollback");
    expect([await readFile(join(root, "a"), "utf8"), await readFile(join(root, "b"), "utf8")], name).toEqual(["shipped a", "shipped b"]);
    expect((await readdir(root)).filter((file) => file.endsWith(".tmp")), name).toEqual([]);
  }
  const glb = await readFile(join(repo, "public/harbour/kit/dinghy.glb"));
  await writeFile(join(root, "cut.glb"), glb.subarray(0, -4));
  for (const name of exporters) {
    await probe(name, "check", join(repo, "public/harbour/kit/dinghy.glb"));
    await expect(probe(name, "check", join(root, "cut.glb")), name).rejects.toMatchObject({ code: 1, stderr: expect.stringContaining("nothing was published") });
  }
}, 20_000);
